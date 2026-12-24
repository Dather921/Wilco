#define NOMINMAX
#include <windows.h>
#include <wincrypt.h>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <iomanip>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>
#include "c-api.h"

static std::string utf8(const std::wstring& s) {
  if(s.empty())return {};
  int n=WideCharToMultiByte(CP_UTF8,0,s.data(),(int)s.size(),nullptr,0,nullptr,nullptr);
  std::string out(n,0);WideCharToMultiByte(CP_UTF8,0,s.data(),(int)s.size(),out.data(),n,nullptr,nullptr);return out;
}
static std::string json(const std::string& s) {
  std::string o="\"";for(unsigned char c:s){if(c=='"'||c=='\\'){o+='\\';o+=c;}else if(c<32)o+=' ';else o+=c;}return o+'"';
}
static std::string now(){SYSTEMTIME t;GetSystemTime(&t);char b[40];sprintf_s(b,"%04d-%02d-%02dT%02d:%02d:%02d.%03dZ",t.wYear,t.wMonth,t.wDay,t.wHour,t.wMinute,t.wSecond,t.wMilliseconds);return b;}
static std::vector<float> decode(const std::string& b64){
  if(b64.size()>24000)throw std::runtime_error("Audio block too large");DWORD n=0;
  if(!CryptStringToBinaryA(b64.c_str(),(DWORD)b64.size(),CRYPT_STRING_BASE64,nullptr,&n,nullptr,nullptr)||n%2)throw std::runtime_error("Invalid PCM");
  std::vector<BYTE> bytes(n);if(!CryptStringToBinaryA(b64.c_str(),(DWORD)b64.size(),CRYPT_STRING_BASE64,bytes.data(),&n,nullptr,nullptr))throw std::runtime_error("Invalid base64");
  std::vector<float> out(n/2);for(size_t i=0;i<out.size();++i)out[i]=(int16_t)(bytes[2*i]|bytes[2*i+1]<<8)/32768.f;return out;
}
int wmain(int argc,wchar_t** argv){
  try{
    std::string wake,revise,defs;std::filesystem::path model;
    for(int i=1;i+1<argc;i+=2){std::wstring k=argv[i];if(k==L"--model")model=argv[i+1];else if(k==L"--wake")wake=utf8(argv[i+1]);else if(k==L"--revise")revise=utf8(argv[i+1]);else if(k==L"--keywords")defs=utf8(argv[i+1]);else throw std::runtime_error("Unknown option");}
    if(model.empty()||wake.empty()||revise.empty()||defs.empty())throw std::runtime_error("Missing KWS configuration");
    std::string encoder=utf8((model/L"encoder.onnx").wstring()),decoder=utf8((model/L"decoder.onnx").wstring()),joiner=utf8((model/L"joiner.onnx").wstring()),tokens=utf8((model/L"tokens.txt").wstring());
    SherpaOnnxKeywordSpotterConfig config{};config.feat_config.sample_rate=16000;config.feat_config.feature_dim=80;
    config.model_config.transducer.encoder=encoder.c_str();config.model_config.transducer.decoder=decoder.c_str();config.model_config.transducer.joiner=joiner.c_str();config.model_config.tokens=tokens.c_str();config.model_config.provider="cpu";config.model_config.num_threads=1;
    config.max_active_paths=4;config.num_trailing_blanks=1;config.keywords_score=1.f;config.keywords_threshold=.35f;config.keywords_buf=defs.c_str();config.keywords_buf_size=(int)defs.size();
    const auto* kws=SherpaOnnxCreateKeywordSpotter(&config);if(!kws)throw std::runtime_error("Unable to load keyword model");
    const SherpaOnnxOnlineStream* stream=nullptr;std::string mode="off",line,lastKind;int64_t samples=0,base=0,lastAt=-32000;
    auto reset=[&](){if(stream)SherpaOnnxDestroyOnlineStream(stream);stream=nullptr;base=samples;if(mode!="off"){stream=SherpaOnnxCreateKeywordStream(kws);if(!stream)throw std::runtime_error("Unable to create KWS stream");}};
    std::cout<<"{\"type\":\"ready\",\"engine\":\"sherpa-onnx\",\"runtime\":\"2.0.3\",\"device\":\"cpu\",\"threshold\":0.35,\"chunkMs\":160}"<<std::endl;
    while(std::getline(std::cin,line)){
      if(line=="exit")break;
      if(line=="wake"||line=="stop"||line=="off"){if(mode!=line){mode=line;reset();}continue;}
      if(line.rfind("audio:",0)!=0)throw std::runtime_error("Invalid audio protocol");
      auto audio=decode(line.substr(6));samples+=(int64_t)audio.size();
      if(!stream)continue;
      SherpaOnnxOnlineStreamAcceptWaveform(stream,16000,audio.data(),(int)audio.size());
      while(SherpaOnnxIsKeywordStreamReady(kws,stream)){
        SherpaOnnxDecodeKeywordStream(kws,stream);const auto* r=SherpaOnnxGetKeywordResult(kws,stream);
        if(r&&r->keyword&&*r->keyword){
          std::string word=r->keyword,kind=word==wake?"wake":word==revise?"revise":"";
          if(!kind.empty()&&(kind!=lastKind||samples-lastAt>=19200)&&r->count>0&&r->timestamps){
            double first=r->start_time+r->timestamps[0],last=r->start_time+r->timestamps[r->count-1]+.08;
            int64_t start=std::clamp(base+(int64_t)std::llround(first*16000),base,samples),end=std::clamp(base+(int64_t)std::llround(last*16000),start,samples);
            std::cout<<"{\"type\":\"keyword\",\"engine\":\"sherpa-onnx\",\"kind\":"<<json(kind)<<",\"text\":"<<json(word)<<",\"threshold\":0.35,\"detectedAt\":"<<json(now())<<",\"audioPositionMs\":"<<start/16.0<<",\"audioDurationMs\":"<<(end-start)/16.0<<",\"receivedSamples\":"<<samples<<"}"<<std::endl;
            lastKind=kind;lastAt=samples;mode="off";
          }
          SherpaOnnxDestroyKeywordResult(r);reset();break;
        }
        if(r)SherpaOnnxDestroyKeywordResult(r);
      }
    }
    if(stream)SherpaOnnxDestroyOnlineStream(stream);SherpaOnnxDestroyKeywordSpotter(kws);return 0;
  }catch(const std::exception& e){std::cout<<"{\"type\":\"error\",\"message\":"<<json(e.what())<<"}"<<std::endl;return 2;}
}
